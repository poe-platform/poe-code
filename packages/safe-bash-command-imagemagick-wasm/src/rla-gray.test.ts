import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/rla-gray.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// OpenImageIO 3.2.3.0 recorded 7x3 grayscale, grayscale+matte, RGB and RGBA
// inputs and exact 16-bit RGBA output. Repeated matte rows also include authored
// transparent/opaque samples alongside the recorded intermediate alpha.
for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  test(`RLA ${fixture.name} preserves color and matte via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.rla', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick', args: [mode === 'filename' ? 'rla:/input.rla' : 'rla:-',
          '-depth', '16', '-endian', 'MSB', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(8000),
        stdin: toByteSource(mode === 'stdin' ? input : ''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), Buffer.from(fixture.rgba16, 'base64'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.rla')), input);
    } finally { await fs.destroy(); }
  });
}
