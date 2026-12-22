import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded FFmpeg 7.0.2 software RGBA: hwdownload returns ENOSYS (218),
// "Impossible to convert between the formats", and no output bytes.
for (const [width, height] of [[16, 16], [32, 16], [32, 32]] as const) {
  for (const frames of [1, 3]) {
    test(`hwdownload rejects ${frames} software RGBA frames at ${width}x${height}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Uint8Array.from({ length: width * height * 4 * frames }, (_, i) => {
        const pixel = Math.floor(i / 4);
        return (23 * (pixel % width) + 11 * (Math.floor(pixel / width) % height) +
          37 * (i % 4) + 53 * Math.floor(pixel / (width * height))) % 256;
      });
      try {
        await writeFuseFile(fs, '/in', input);
        let stderr = '', stdoutBytes = 0, checks = 0, reserved = 0, peak = 0;
        const result = await createFfmpegCommand({ limits: {
          memoryBytes: 64 * 1024 * 1024, maxInputBytes: input.length,
          maxOutputBytes: 1024, maxOperations: 1000, timeoutMs: 5000
        } }).execute({
          command: 'ffmpeg', args: ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgba',
            '-video_size', `${width}x${height}`, '-framerate', '4', '-i', '/in',
            '-vf', 'hwdownload', '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out'],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdoutBytes += bytes.length; } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) {
            reserved += bytes; peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 218, stderr);
        assert.ok(stderr.includes('Impossible to convert between the formats'), stderr);
        assert.equal(stdoutBytes, 0);
        await assert.rejects(readFuseFile(fs, '/out'), { code: 'ENOENT' });
        assert.deepEqual(await readFuseFile(fs, '/in'), input);
        assert.ok(checks > 0);
        assert.ok(peak > 0 && peak <= 64 * 1024 * 1024 + 2 * 65536);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    });
  }
}

// Independent controls: software passthrough and flips remain available.
test('software RGBA passthrough and flips preserve exact pixels', async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => {
    const pixel = Math.floor(i / 4);
    return (23 * (pixel % 16) + 11 * Math.floor(pixel / 16) + 37 * (i % 4)) % 256;
  });
  try {
    await writeFuseFile(fs, '/in', input);
    for (const filter of ['null', 'hflip', 'vflip']) {
      let stderr = '';
      const result = await createFfmpegCommand().execute({
        command: 'ffmpeg', args: ['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgba',
          '-video_size', '16x16', '-framerate', '4', '-i', '/in', '-vf', filter,
          '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const expected = input.map((_, i) => {
        const pixel = Math.floor(i / 4), x = pixel % 16, y = Math.floor(pixel / 16);
        return input[((filter === 'vflip' ? 15 - y : y) * 16 +
          (filter === 'hflip' ? 15 - x : x)) * 4 + i % 4]!;
      });
      assert.deepEqual(await readFuseFile(fs, '/out'), expected, filter);
    }
  } finally { await fs.destroy(); }
});
