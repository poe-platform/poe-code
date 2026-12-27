import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pict-rgb555.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Authored packed direct16 and direct32 pixels, independently checked with
// TwelveMonkeys ImageIO. RGB555 uses bit replication: (v << 3) | (v >> 2).
// Widths 8 and 128 exercise both scanline prefix sizes; black/direct32 are controls.
for (const fixture of fixtures) for (const png of [false, true]) {
  test(`PICT preserves ${fixture.name} through ${png ? 'PNG conversion' : 'direct reading'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.source, 'base64');
    try {
      await writeFuseFile(fs, '/in.pict', input);
      const commands = png
        ? [['/in.pict', '/mid.png'], ['/mid.png', '-depth', '8', 'rgba:/out.raw']]
        : [['/in.pict', '-depth', '8', 'rgba:/out.raw']];
      for (const args of commands) {
        let stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args, fs, cwd: '/', env: {},
          stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
      }
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pict')), input);
    } finally { await fs.destroy(); }
  });
}
