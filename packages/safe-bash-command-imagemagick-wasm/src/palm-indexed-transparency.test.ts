import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import fixtures from './fixtures/palm-indexed-transparency.json' with { type: 'json' };
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded version-2 Palm bitmaps. Indices 0 and 1 share RGB but only the
// designated index is transparent; index 2 is a distinct-color control.
// Sparse variants use indices 2, 19, 73, 254. Direct color uses an RGB key,
// so both matching pixels are transparent regardless of transparentIndex.
for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  test(`${fixture.id} via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'hex');
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.palm', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick', args: [mode === 'filename' ? 'palm:/input.palm' : 'palm:-',
          '-format', '%w,%h', '-write', 'info:/dimensions', '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(mode === 'stdin' ? input : ''),
        signal: AbortSignal.timeout(8000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(Buffer.from(await readFuseFile(fs, '/dimensions')).toString(),
        `${fixture.width},${fixture.height}`);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), Buffer.from(fixture.rgba, 'hex'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.palm')), input);
    } finally { await fs.destroy(); }
  });
}
