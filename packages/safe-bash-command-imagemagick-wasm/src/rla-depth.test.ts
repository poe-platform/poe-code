import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/rla-depth.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// OpenImageIO 3.2.3.0 recorded RGB and mixed 8/16-bit color/matte inputs
// with exact big-endian RGBA16 output. Derived repeated rows retain recorded
// samples and use non-contiguous scanline offsets; width 129 splits RLE runs.
for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  test(`RLA ${fixture.id} preserves color and matte via ${mode}`, async () => {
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

for (const [name, encoded] of [
  ['missing low byte plane', [6, 0x12]],
  ['run beyond the channel extent', [14, 0x12]],
  ['literal longer than its record', [0xf9, 0x12]],
] as const) {
  test(`RLA rejects ${name}`, async () => {
    const fixture = fixtures.find(({ id }) => id === 'rla4-rgb16-a16-w7')!;
    const input = Buffer.from(fixture.input, 'base64');
    const offset = input.readUInt32BE(744);
    input.writeUInt16BE(encoded.length, offset);
    input.set(encoded, offset + 2);
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.rla', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['rla:/input.rla', '-depth', '16', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(8000),
        stdin: toByteSource(''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /corrupt image/i);
    } finally { await fs.destroy(); }
  });
}
