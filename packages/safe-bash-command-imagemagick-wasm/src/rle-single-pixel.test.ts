import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/rle-single-pixel.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded literal/run inputs and exact RGBA pixels verified with Netpbm
// 11.5.2, plus its black/white files with the history comment removed.
// Authored RGBA and varied 3x2 RGB controls cover the final plane and row order.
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

for (const opcode of [5, 6]) {
  test(`Utah RLE opcode ${opcode} rejects a sample at the allocation end`, async () => {
    const fs = createMemoryFuseFileSystem();
    // One RGB pixel allocates four bytes; plane 4 is outside that allocation.
    const input = Buffer.from([0x52, 0xcc, 0, 0, 0, 0, 1, 0, 1, 0, 2, 3, 8, 0, 0, 0,
      2, 4, opcode, 0, 17, 0, 7, 0]);
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.rle', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['rle:/input.rle', '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(8000), stdin: toByteSource(''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /unable to read image data/);
    } finally { await fs.destroy(); }
  });
}
