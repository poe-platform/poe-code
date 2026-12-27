import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/psd-indexed-transparency.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Base matrix: psd-tools checked indices and resources; Pillow independently
// expanded the palette with resource 1047 transparency. Additional cases omit
// the color-count resource or give a short/out-of-range transparency resource.
for (const fixture of fixtures) {
  test(`Photoshop indexed transparency: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    const filename = '/in.' + fixture.extension;
    try {
      await writeFuseFile(fs, filename, input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: [filename + '[0]', '-depth', '8', '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), Buffer.from(fixture.pixels, 'hex'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, filename)), input);
    } finally { await fs.destroy(); }
  });
}
