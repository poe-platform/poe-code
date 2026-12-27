import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import fixtures from './fixtures/wpg-frame-palette.json' with { type: 'json' };
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently authored WPG1/WPG2 4/8-bit records and exact RGBA pixels,
// checked with libwpg 0.3.4 for shared (once), repeated (each), and changed
// palettes across differently sized bitmaps. Additional mixed-depth fixtures
// replace the first bitmap with monochrome or RGB to test palette isolation.
for (const fixture of fixtures) for (const mode of ['filename', 'stdin']) {
  for (const selection of ['', '[0]', '[1]', '[2]', '[1-2]']) {
    test(`WPG frame palette ${fixture.name}${selection} via ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.source, 'base64');
      const frames = selection === '' ? fixture.frames : selection === '[1-2]'
        ? fixture.frames.slice(1) : [fixture.frames[Number(selection[1])]!];
      let stderr = '';
      try {
        await writeFuseFile(fs, '/input.wpg', input);
        await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
        const result = await createMagickCommand().execute({
          command: 'magick', args: [(mode === 'filename' ? 'wpg:/input.wpg' : 'wpg:-') + selection,
            '-format', '%w,%h;', '-write', 'info:/dimensions', '-depth', '8', 'rgba:/out.rgba'],
          fs, cwd: '/', env: {}, stdin: toByteSource(mode === 'stdin' ? input : ''),
          signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
        assert.equal(Buffer.from(await readFuseFile(fs, '/dimensions')).toString(),
          frames.map(frame => `${frame.width},${frame.height};`).join(''));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')),
          Buffer.concat(frames.map(frame => Buffer.from(frame.pixels, 'base64'))));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.wpg')), input);
      } finally { await fs.destroy(); }
    });
  }
}

for (const mode of ['filename', 'stdin']) {
  test(`WPG1 ping stops at the selected frame via ${mode}`, async () => {
    const fixture = fixtures.find(value => value.name === 'v1-d4-once-frames3')!;
    const input = Buffer.from(fixture.source, 'base64');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/input.wpg', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['identify', '-ping',
          '-format', '%w,%h;', (mode === 'filename' ? 'wpg:/input.wpg' : 'wpg:-') + '[0]'],
        fs, cwd: '/', env: {}, stdin: toByteSource(mode === 'stdin' ? input : ''),
        signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr, stdout },
        { exitCode: 0, stderr: '', stdout: '4,2;' });
    } finally { await fs.destroy(); }
  });
}
