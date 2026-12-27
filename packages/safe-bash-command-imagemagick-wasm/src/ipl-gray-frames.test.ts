import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/ipl-gray-frames.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded unsigned grayscale/RGB stacks, independently checked with
// Bio-Formats 8.1.1: both endian markers, 8/16-bit samples, and Z/T stacks.
for (const fixture of fixtures) for (const stdin of [false, true]) {
  test(`IPL ${fixture.id}, ${stdin ? 'stdin' : 'file'}`, async () => {
    const input = Buffer.from(fixture.input, 'base64');
    const expected = Buffer.from(fixture.rgba16, 'base64');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      await writeFuseFile(fs, '/in.ipl', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const result = await createMagickCommand().execute({
        command: 'magick',
        args: [stdin ? 'ipl:-' : 'ipl:/in.ipl', '-format', '%wx%h;', '-write', 'info:',
          '-depth', '16', '-endian', 'MSB', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, stdin: toByteSource(stdin ? input : ''),
        signal: AbortSignal.timeout(8000),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.equal(stdout, `${fixture.width}x${fixture.height};`.repeat(fixture.frames));
      const actual = Buffer.from(await readFuseFile(fs, '/out.rgba'));
      const frameBytes = fixture.width * fixture.height * 8;
      assert.deepEqual(actual.subarray(0, frameBytes), expected.subarray(0, frameBytes), 'first frame');
      assert.deepEqual(actual, expected, 'all frames, including alpha');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.ipl')), input);
    } finally { await fs.destroy(); }
  });
}
