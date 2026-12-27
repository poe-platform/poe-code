import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/rle-indexed.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Authored Utah RLE inputs and top-to-bottom RGBA pixels checked with Netpbm
// 11.5.2. Widths 7 and 257 exercise short and long ByteData operands. Palette
// entries repeat the byte in both halves of each 16-bit channel value.
for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  test(`Utah RLE ${fixture.name} exact pixels via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.rle', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick', args: [mode === 'filename' ? 'rle:/input.rle' : 'rle:-', '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(8000),
        stdin: toByteSource(mode === 'stdin' ? input : ''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), Buffer.from(fixture.rgba, 'base64'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.rle')), input);
    } finally { await fs.destroy(); }
  });
}
