import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

const clocks = [
  ['10x100', '20x100', '30x100'],
  ['100x1000', '200x1000', '300x1000'],
  ['10x100', '200x1000', '90x300'],
  ['100x1000', '20x100', '90x300'],
  ['3x30', '20x100', '300x1000'],
];

for (const delays of clocks) for (const alpha of [255, 128]) {
  test(`AVIF sequence timing ${delays.join(',')} alpha=${alpha}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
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
      const colors = [0, 255, 0];
      await run([
        ...delays.flatMap((delay, index) => ['(', '-delay', delay, '-size', '8x6',
          `xc:#${colors[index]!.toString(16).padStart(2, '0').repeat(3)}${alpha.toString(16)}`, ')']),
        '-depth', '8', '-write', '/input.miff', '-quality', '100', '-define', 'heic:chroma=444', '/out.avif',
      ]);
      const metadata = await run(['identify', '-verbose', '/out.avif']);
      const durations = [...metadata.matchAll(/Delay: (\d+)x(\d+)/g)]
        .map((match) => Number(match[1]) / Number(match[2]));
      assert.deepEqual(durations, [0.1, 0.2, 0.3]);
      await run(['/out.avif', '-depth', '8', 'rgba:/out.rgba']);
      // The sequence writer coalesces frames, including their alpha compositing.
      await run(['/input.miff', '-coalesce', '-depth', '8', 'rgba:/expected.rgba']);
      assert.deepEqual(await readFuseFile(fs, '/out.rgba'), await readFuseFile(fs, '/expected.rgba'));
    } finally { await fs.destroy(); }
  });
}
