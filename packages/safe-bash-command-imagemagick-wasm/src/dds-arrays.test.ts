import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dds-arrays.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded RGBA8/BC1 textures, cube faces and mip levels have distinct colors.
// Each standalone subresource was checked with Pillow and OpenImageIO; array
// order follows DDS_HEADER_DXT10. Legacy volumes retain base slices only.
for (const fixture of fixtures) for (const allMips of [false, true]) {
  test(`DDS ${fixture.name}, ${allMips ? 'all mipmaps' : 'base images'}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    const frames = fixture.frames.filter(frame => allMips || frame.level === 0);
    try {
      await writeFuseFile(fs, '/in.dds', input);
      await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
      let stdout = '';
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: [
          ...(allMips ? ['-define', 'dds:skip-mipmaps=false'] : []),
          '/in.dds', '-format', '%wx%h\n', '-write', 'info:', '-depth', '8', 'rgba:/out.raw',
        ],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, frames.map(frame => `${frame.width}x${frame.height}\n`).join(''));
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'),
        frames.map(frame => frame.rgba.repeat(frame.width * frame.height)).join(''));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dds')), input);
    } finally { await fs.destroy(); }
  });
}

for (const count of [0, 0x80000001, 0xffffffff]) {
  test(`DDS rejects invalid DX10 cube count ${count}`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === 'cube-array-single-rgba-m1')!;
    const input = Buffer.from(fixture.input, 'base64');
    input.writeUInt32LE(count, 140);
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.dds', input);
      let stderr = '';
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.dds', 'null:'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail('Unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /improper.?image.?header/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.dds')), input);
    } finally { await fs.destroy(); }
  });
}
