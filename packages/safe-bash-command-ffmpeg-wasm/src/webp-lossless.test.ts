import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import sharp from 'sharp';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded FFmpeg 5.1.4/libwebp output decodes to these exact RGBA samples.
const pixels = Buffer.from(
  'ff0000ff0000000000ff00800000ffffff0000ff0000000000ff00800000ffff' +
  '00000000ff0000ff0000ffff00ff008000000000ff0000ff0000ffff00ff0080' +
  '00ff00800000ffff00000000ff0000ff00ff00800000ffff00000000ff0000ff', 'hex');

for (const [codec, frames, fps] of [['libwebp', 1, 5], ['libwebp_anim', 1, 5],
  ['libwebp_anim', 3, 5], ['libwebp_anim', 3, 10]] as const) {
  test(`${codec} preserves exact RGBA for ${frames} frames at ${fps} fps`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '';
    try {
      await writeFuseFile(fs, '/in', pixels);
      const result = await createFfmpegCommand().execute({ command: 'ffmpeg', fs, cwd: '/', env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        args: ['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '4x2',
          '-framerate', String(fps), '-i', '/in', '-frames:v', String(frames), '-c:v', codec,
          '-lossless', '1', '-loop', '2', '-f', 'webp', '/out.webp'] });
      assert.equal(result.exitCode, 0, stderr);
      const bytes = Buffer.from(await readFuseFile(fs, '/out.webp'));
      const decoded = sharp(bytes, { animated: true });
      const metadata = await decoded.metadata();
      assert.equal(metadata.width, 4);
      assert.equal(metadata.height, 2 * frames);
      if (frames > 1) {
        assert.equal(metadata.pages, frames);
        assert.deepEqual(metadata.delay, Array(frames).fill(1000 / fps));
        assert.equal(metadata.loop, 2);
      }
      assert.deepEqual(await decoded.ensureAlpha().raw().toBuffer(), pixels.subarray(0, 32 * frames));
    } finally { await fs.destroy(); }
  });
}

test('WebP defaults to lossy encoding and rejects invalid lossless values', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  const context = { command: 'ffmpeg', fs, cwd: '/', env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  try {
    await writeFuseFile(fs, '/in', pixels);
    const args = ['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '4x2',
      '-i', '/in', '-frames:v', '1', '-c:v', 'libwebp_anim'];
    for (const options of [[], ['-lossless', '0']]) {
      const result = await createFfmpegCommand().execute({ ...context, args: [...args, ...options, '/out.webp'] });
      assert.equal(result.exitCode, 0, stderr);
      const bytes = Buffer.from(await readFuseFile(fs, '/out.webp'));
      assert.ok(bytes.includes(Buffer.from('VP8 ')), 'expected a lossy VP8 image');
      assert.notDeepEqual(await sharp(bytes).ensureAlpha().raw().toBuffer(), pixels.subarray(0, 32));
    }
    for (const value of ['-1', '2', 'invalid']) {
      stderr = '';
      const result = await createFfmpegCommand().execute({ ...context,
        args: [...args, '-lossless', value, '/invalid.webp'] });
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes('lossless'), stderr);
    }
  } finally { await fs.destroy(); }
});
