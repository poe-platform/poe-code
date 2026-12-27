import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/viff-scalars.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded authored VIFF bytes: scalar = 2 * byte - 127 (big endian) or
// 2 * byte + 11 (little endian). Each image spans byte 0..255 across its bands.
// Constants normalize to black at zero and white otherwise. Typed palette
// indices, bytes and bitmap controls retain their existing units. No decoder
// or native executable supplies the expected pixels.
for (const fixture of fixtures) for (const prefix of ['', 'xv:']) test(`VIFF preserves ${fixture.name} RGBA via ${prefix || 'auto'}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.viff', input);
    await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: [prefix + '/in.viff', '-depth', '8', 'rgba:/out.raw'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() { assert.fail('Unexpected stdout'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.rgba);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.viff')), input);
  } finally { await fs.destroy(); }
});
