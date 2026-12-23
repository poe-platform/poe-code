import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixture from './png-chromaticity-reset.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

for (const entry of fixture.cases) test(`PNG chromaticity ${entry.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await writeFuseFile(fs, '/in.png', Buffer.from(fixture.input, 'hex'));
    const result = await createMagickCommand().execute({
      command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
      args: ['/in.png', ...entry.options, '-depth', '8', '-define', 'png:color-type=6',
        '-write', '/out.png', '-write', '/out.miff', '+delete', '/out.png', 'rgba:/out.raw'],
      signal: AbortSignal.timeout(10000), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr.includes('invalid chromaticities'), entry.warning, stderr);
    if (!entry.warning) assert.equal(stderr, '');
    const png = Buffer.from(await readFuseFile(fs, '/out.png'));
    const chromaticity: number[][] = [];
    for (let offset = 8; offset < png.length; offset += png.readUInt32BE(offset) + 12) {
      if (png.toString('ascii', offset + 4, offset + 8) !== 'cHRM') continue;
      assert.equal(png.readUInt32BE(offset), 32);
      chromaticity.push(Array.from({ length: 8 }, (_, i) => png.readUInt32BE(offset + 8 + i * 4)));
    }
    assert.deepEqual(chromaticity, entry.chromaticity);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), Buffer.from(fixture.pixels, 'hex'));
    if (entry.name === 'red-primary/reset' || entry.name === 'green-primary/reset') {
      const miff = new TextDecoder().decode(await readFuseFile(fs, '/out.miff'));
      assert.ok(miff.includes(`${entry.name.split('/')[0]}=0,0`));
    }
  } finally { await fs.destroy(); }
});

for (const { flags, exitCode, warning } of [
  { flags: ['-quiet'], exitCode: 0, warning: false },
  { flags: ['-regard-warnings'], exitCode: 1, warning: true },
  { flags: ['-define', 'png:exclude-chunk=cHRM'], exitCode: 0, warning: false },
]) test(`PNG chromaticity warning controls: ${flags.join(' ')}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await writeFuseFile(fs, '/in.png', Buffer.from(fixture.input, 'hex'));
    const result = await createMagickCommand().execute({
      command: 'magick', fs, cwd: '/', env: {}, stdin: toByteSource(''),
      args: ['/in.png', ...flags, '+green-primary', '/out.png'],
      signal: AbortSignal.timeout(10000), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, exitCode, stderr);
    assert.equal(stderr.includes('invalid chromaticities'), warning, stderr);
    if (!warning) assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});
