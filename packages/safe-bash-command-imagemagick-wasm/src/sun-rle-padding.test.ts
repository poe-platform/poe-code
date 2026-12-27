import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/sun-rle-padding.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Authored pixels and Sun Raster bytes, with each row padded to an even byte
// count. Raw/RLE pairs cover odd grayscale, palette and BGR rows, monochrome
// byte/word boundaries, and aligned BGR/ABGR controls. Padding includes literal
// and repeated 0x80 escapes; expected pixels do not come from another decoder.
for (const fixture of fixtures) test(`Sun Raster preserves ${fixture.name} RGBA`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.ras', input);
    await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.ras', '-depth', '8', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() { assert.fail('Unexpected stdout'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.rgba);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.ras')), input);
  } finally { await fs.destroy(); }
});
