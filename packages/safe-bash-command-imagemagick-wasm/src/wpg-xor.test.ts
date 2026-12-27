import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/wpg-xor.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored WPG2 records and exact RGBA pixels, also checked with
// libwpg 0.3.4. Packed 1/2/4-bit rows include unused final bits; RGB uses DSZ=3.
// xor-one must reset before row 3; xor-each must use row 2's decoded pixels.
for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  test(`${fixture.name} decodes exact pixels via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.data, 'base64');
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.wpg', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick', args: [mode === 'filename' ? 'wpg:/input.wpg' : 'wpg:-',
          '-depth', '8', 'rgba:/out.rgba'], fs, cwd: '/', env: {},
        stdin: toByteSource(mode === 'stdin' ? input : ''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), Buffer.from(fixture.pixels, 'base64'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.wpg')), input);
    } finally { await fs.destroy(); }
  });
}
