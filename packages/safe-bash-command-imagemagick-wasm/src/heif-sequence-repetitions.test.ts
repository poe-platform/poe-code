import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/heif-sequence-repetitions.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded libavif 1.3.0 RGB/RGBA sequences, independently decoded with libavif.
// repetitionCount -1/0/1/3 means infinite/1/2/4 total plays; each has three 8x6
// frames lasting 100/200/300 ms. No native reference tools are needed at test time.
for (const fixture of fixtures) for (const gif of [false, true]) {
  test(`AVIF repetitions ${fixture.name} gif=${gif}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    try {
      await writeFuseFile(fs, '/input.avif', input);
      const run = async (args: string[]) => {
        let stdout = '', stderr = '';
        const result = await createMagickCommand().execute({
          command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
          signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, '');
        return stdout;
      };
      let path = '/input.avif';
      if (gif) {
        path = '/out.gif';
        await run(['/input.avif', '-depth', '8', path]);
        const bytes = Buffer.from(await readFuseFile(fs, path));
        const extension = bytes.indexOf('NETSCAPE2.0');
        if (fixture.iterations === 1) assert.equal(extension, -1, 'one play needs no loop extension');
        else {
          assert.notEqual(extension, -1);
          assert.equal(bytes.readUInt16LE(extension + 13),
            fixture.iterations === 0 ? 0 : fixture.iterations - 1);
        }
      }
      const metadata = await run(['identify', '-verbose', path]);
      assert.deepEqual([...metadata.matchAll(/Delay: (\d+)x(\d+)/g)]
        .map((match) => Number(match[1]) / Number(match[2])), [0.1, 0.2, 0.3]);
      // identify omits Iterations for a single playback.
      assert.deepEqual([...metadata.matchAll(/Iterations: (\d+)/g)].map((match) => Number(match[1])),
        fixture.iterations === 1 ? [] : Array(3).fill(fixture.iterations));
      await run([path, '-depth', '8', 'rgba:/out.rgba']);
      let expected = Buffer.from(fixture.rgba, 'base64');
      if (gif) {
        // GIF quantizes alpha; the explicit-loop control must yield identical pixels.
        await run(['/input.avif', '-loop', String(fixture.iterations), '-depth', '8', '/control.gif']);
        await run(['/control.gif', '-depth', '8', 'rgba:/control.rgba']);
        expected = Buffer.from(await readFuseFile(fs, '/control.rgba'));
      }
      assert.equal(expected.length, 3 * 8 * 6 * 4);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.avif')), input);
    } finally { await fs.destroy(); }
  });
}
