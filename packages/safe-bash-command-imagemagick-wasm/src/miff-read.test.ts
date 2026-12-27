import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/miff-read.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// GraphicsMagick 1.3.42 Q16 encoded these 7x3 RGB/RGBA/gray/CMYK fixtures
// from authored 8/16-bit samples; expected pixels are big-endian 16-bit samples.
for (const fixture of fixtures) test(`MIFF reads exact ${fixture.name} samples`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
  try {
    await writeFuseFile(fs, '/in.miff', input);
    await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
    let stderr = '';
    const result = await createMagickCommand().execute({
      command: 'magick', args: ['/in.miff', '-depth', '16', '-endian', 'MSB', `${fixture.format}:/out.raw`],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.pixels);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.miff')), input);
  } finally { await fs.destroy(); }
});
