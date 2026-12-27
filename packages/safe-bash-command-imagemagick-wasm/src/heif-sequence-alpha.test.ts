import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/heif-sequence-alpha.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// ImageMagick 7.1.2-38 MIFF inputs and recorded native -coalesce RGBA samples.
// Cover None/Background/Previous disposal, inset/oversize/negative offsets,
// inactive/enabled alpha, and opaque/binary-transparent source pixels. Explicit
// coalescing runs twice (once here, once in the writer), as in the native oracle.
for (const fixture of fixtures) for (const coalesce of [false, true]) {
  test(`AVIF sequence alpha ${fixture.name} coalesce=${coalesce}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    try {
      await writeFuseFile(fs, '/input.miff', input);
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
      await run(['/input.miff', '-coalesce', '-depth', '8', 'rgba:/before.rgba']);
      assert.equal(Buffer.from(await readFuseFile(fs, '/before.rgba')).toString('hex'), fixture.rgba,
        'native compositing before encoding');
      await run(['/input.miff', ...(coalesce ? ['-coalesce'] : []),
        '-depth', '8', '-quality', '100', '-define', 'heic:chroma=444', '/out.avif']);
      const metadata = await run(['identify', '-verbose', '/out.avif']);
      assert.deepEqual([...metadata.matchAll(/Geometry: (\d+x\d+)/g)].map(match => match[1]),
        ['8x6', '8x6', '8x6']);
      assert.deepEqual([...metadata.matchAll(/Delay: (\d+)x(\d+)/g)]
        .map(match => Number(match[1]) / Number(match[2])), [0.1, 0.2, 0.3]);
      await run(['/out.avif', '-depth', '8', 'rgba:/out.rgba']);
      const actual = await readFuseFile(fs, '/out.rgba');
      const expected = Buffer.from(coalesce ? fixture.explicitRgba : fixture.rgba, 'hex');
      assert.equal(actual.length, expected.length);
      assert.deepEqual(actual.filter((_, index) => index % 4 === 3),
        new Uint8Array(expected.filter((_, index) => index % 4 === 3)), 'opaque and transparent masks');
      // Transparent RGB is unspecified by the codec; compare displayed colors.
      for (let offset = 0; offset < actual.length; offset += 4) {
        for (let channel = 0; channel < 3; channel++) {
          assert.equal(actual[offset + channel]! * actual[offset + 3]!,
            expected[offset + channel]! * expected[offset + 3]!, `displayed sample ${offset + channel}`);
        }
      }
      assert.deepEqual(await readFuseFile(fs, '/input.miff'), new Uint8Array(input));
    } finally { await fs.destroy(); }
  });
}
