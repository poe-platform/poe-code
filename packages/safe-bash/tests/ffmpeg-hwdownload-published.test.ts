import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand } from '../src/commands/ffmpeg/index.js';

test('bundled ffmpeg reports software hwdownload as an impossible conversion', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => {
      const pixel = Math.floor(i / 4);
      return (23 * (pixel % 16) + 11 * Math.floor(pixel / 16) + 37 * (i % 4)) % 256;
    });
    await writeFuseFile(fs, '/in', input);
    let stderr = '', stdoutBytes = 0;
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgba',
        '-video_size', '16x16', '-framerate', '4', '-i', '/in', '-vf', 'hwdownload',
        '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', 'pipe:1'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdoutBytes += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 218, stderr);
    assert.ok(stderr.includes('Impossible to convert between the formats'), stderr);
    assert.equal(stdoutBytes, 0);
    assert.deepEqual(await readFuseFile(fs, '/in'), input);
  } finally { await fs.destroy(); }
});
