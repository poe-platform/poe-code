import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/tga-grayalpha.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Authored RGBA, independently checked with Pillow for grayscale+alpha.
// Covers origins, embedded-NUL image IDs, raw/RLE and 128-pixel packets.
for (const fixture of fixtures) test(`TGA preserves ${fixture.name} RGBA`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.tga', input);
    await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.tga', '-depth', '8', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() { assert.fail('Unexpected stdout'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.rgba);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.tga')), input);
  } finally { await fs.destroy(); }
});
