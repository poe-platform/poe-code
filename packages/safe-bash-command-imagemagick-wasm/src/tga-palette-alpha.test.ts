import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/tga-palette-alpha.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// TGA 2.0 palettes declare useful alpha (extension attribute type 3).
// Expected RGBA follows A1R5G5B5/BGR(A), including the hidden green at alpha 0.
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
