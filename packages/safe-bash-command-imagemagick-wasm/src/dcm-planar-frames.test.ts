import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/dcm-planar-frames.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded planar RGB8 frames, independently decoded with pydicom 3.0.1,
// in Explicit and Implicit VR Little Endian transfer syntaxes.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  for (const selection of ['all', 'last', 'post0', 'post1']) {
    test(`DICOM ${fixture.id} selection=${selection}, stdin=${stdin}`, async () => {
      const input = Buffer.from(fixture.input, 'base64');
      const index = selection === 'last' ? fixture.frames.length - 1 : selection === 'post0' ? 0 : 1;
      const frames = selection === 'all' ? fixture.frames : fixture.frames.slice(index, index + 1);
      const suffix = selection === 'last' ? `[${fixture.frames.length - 1}]` : '';
      const post = selection === 'post0' ? ['-delete', '1--1']
        : selection === 'post1' ? ['-delete', fixture.frames.length === 3 ? '0,2' : '0'] : [];
      const fs = createMemoryFuseFileSystem();
      let stdout = '', stderr = '';
      try {
        await writeFuseFile(fs, '/input.dcm', input);
        await writeFuseFile(fs, '/output.rgba', Buffer.from('sentinel'));
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: [`dcm:${stdin ? '-' : '/input.dcm'}${suffix}`, ...post,
            '-format', '%wx%h;', '-write', 'info:', '-depth', '16', '-endian', 'MSB', 'rgba:/output.rgba'],
          fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
        assert.equal(stdout, `${fixture.width}x${fixture.height};`.repeat(frames.length));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/output.rgba')),
          Buffer.concat(frames.map(frame => Buffer.from(frame, 'base64'))));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.dcm')), input);
      } finally { await fs.destroy(); }
    });
  }
}
