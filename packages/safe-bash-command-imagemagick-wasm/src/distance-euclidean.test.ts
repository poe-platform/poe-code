import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// ImageMagick 7.1.2-35 Q16-HDRI: distance from a zero seed for offsets (x,y),
// row-major over 0..4. Radius two adds the direct (2,1) step: 224 instead of 241.
const kernels = [
  { kernel: 'Euclidean:1,100', distances: [
    0, 100, 200, 300, 400,
    100, 141, 241, 341, 441,
    200, 241, 283, 383, 483,
    300, 341, 383, 424, 524,
    400, 441, 483, 524, 566,
  ] },
  { kernel: 'Euclidean:2,100', distances: [
    0, 100, 200, 300, 400,
    100, 141, 224, 324, 424,
    200, 224, 283, 365, 447,
    300, 324, 365, 424, 506,
    400, 424, 447, 506, 566,
  ] },
  { kernel: 'Manhattan:1,100', distances: [
    0, 100, 200, 300, 400,
    100, 200, 300, 400, 500,
    200, 300, 400, 500, 600,
    300, 400, 500, 600, 700,
    400, 500, 600, 700, 800,
  ] },
];
const layouts = [
  { name: 'center', seeds: [[2, 2], [0, 0], [4, 4], [1, 2]] },
  { name: 'corners', seeds: [[0, 4], [4, 0], [2, 2], [3, 1]] },
] as const;

for (const { kernel, distances } of kernels) for (const { name, seeds } of layouts) for (const channel of ['RGB', 'A']) {
  test(`${kernel} preserves every RGBA16 sample with ${name} seeds and ${channel} selection`, async () => {
    const pixels = Buffer.alloc(5 * 5 * 8, 255);
    for (const [component, [x, y]] of seeds.entries()) pixels.writeUInt16BE(0, (y * 5 + x) * 8 + component * 2);
    const expected = Buffer.from(pixels);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) for (const [component, [sx, sy]] of seeds.entries()) {
      if (channel === 'A' ? component !== 3 : component === 3) continue;
      expected.writeUInt16BE(distances[Math.abs(y - sy) * 5 + Math.abs(x - sx)]!, (y * 5 + x) * 8 + component * 2);
    }
    const input = Buffer.concat([Buffer.from('P7\nWIDTH 5\nHEIGHT 5\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n'), pixels]);
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/in.pam', input);
      const result = await createMagickCommand().execute({
        command: 'magick', args: ['/in.pam', '-channel', channel, '-morphology', 'Distance', kernel,
          '-depth', '16', '-endian', 'MSB', 'rgba:/out.raw'],
        fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.raw')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pam')), input);
    } finally { await fs.destroy(); }
  });
}
