import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import sharp from 'sharp';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Three 4x2 frames with moving opaque, half-transparent and transparent pixels.
const input = Buffer.from(
  'ff0000ff0000000000ff00800000ffffff0000ff0000000000ff00800000ffff' +
  '00000000ff0000ff0000ffff00ff008000000000ff0000ff0000ffff00ff0080' +
  '00ff00800000ffff00000000ff0000ff00ff00800000ffff00000000ff0000ff', 'hex');

for (const [codec, frames, fps] of [
  ['libwebp_anim', 3, 5], ['libwebp_anim', 3, 10], ['libwebp', 1, 5]
] as const) {
  test(`${codec} writes one WebP with ${frames} frames at ${fps} fps using default encoder options`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/in', input);
      const result = await createFfmpegCommand().execute({ command: 'ffmpeg', fs, cwd: '/', env: {},
        stdin: (async function* () {})(), signal: AbortSignal.timeout(10000), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        args: ['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '4x2',
          '-framerate', String(fps), '-i', '/in', '-frames:v', String(frames), '-c:v', codec,
          '-loop', '2', '-f', 'webp', '/out.webp'] });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['in', 'out.webp']);
      const bytes = Buffer.from(await readFuseFile(fs, '/out.webp'));
      assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
      assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
      assert.ok(bytes.includes(Buffer.from('VP8 ')), 'default encoder must retain lossy WebP');
      const decoded = sharp(bytes, { animated: true });
      const metadata = await decoded.metadata();
      assert.equal(metadata.width, 4);
      assert.equal(metadata.height, 2 * frames);
      if (frames > 1) {
        assert.equal(metadata.pages, frames);
        assert.deepEqual(metadata.delay, Array(frames).fill(1000 / fps));
        assert.equal(metadata.loop, 2);
      }
      const pixels = await decoded.ensureAlpha().raw().toBuffer();
      assert.equal(pixels.length, 32 * frames);
      // Default lossy RGB values vary; exact alpha positions establish frame order.
      assert.deepEqual([...pixels].filter((_, i) => i % 4 === 3),
        [...input.subarray(0, 32 * frames)].filter((_, i) => i % 4 === 3));
    } finally { await fs.destroy(); }
  });
}
