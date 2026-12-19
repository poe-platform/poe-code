import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, FsError } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

for (const frameCount of [4, 60]) test(`ffprobe emits ${frameCount} complete frames with bounded stdout writes`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'ffprobe', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    const pixels = new Uint8Array(frameCount * 16 * 16 * 3);
    for (let frame = 0; frame < frameCount; frame++) {
      const color = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]][frame % 4]!;
      for (let pixel = 0; pixel < 256; pixel++) pixels.set(color, frame * 768 + pixel * 3);
    }
    await writeFuseFile(fs, '/source.rgb', pixels);
    const encoded = await createFfmpegCommand().execute({ ...context, command: 'ffmpeg',
      args: ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', '16x16',
        '-framerate', '4', '-i', '/source.rgb', '-an', '-c:v', 'ffv1', '-pix_fmt', 'bgr0', '/source.mkv'] });
    assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
    stdout.length = 0;
    const args = ['-count_frames', '-show_streams', '-show_frames', '-show_format', '-of', 'json', '/source.mkv'];
    const result = await createFfprobeCommand().execute({ ...context, args });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    const metadata = JSON.parse(Buffer.concat(stdout).toString());
    assert.deepEqual(metadata.frames.map((frame: { pts: number }) => frame.pts), Array.from({ length: frameCount }, (_, i) => i * 250));
    assert.equal(metadata.streams[0].codec_name, 'ffv1');
    assert.equal(metadata.streams[0].nb_read_frames, String(frameCount));
    assert.equal(metadata.format.duration, (frameCount / 4).toFixed(6));
    assert.ok(stdout.length <= 16, `ffprobe used ${stdout.length} writes for ${Buffer.concat(stdout).length} bytes`);
    const complete = Buffer.concat(stdout);
    stdout.length = 0;
    const limited = await createFfprobeCommand({ limits: { maxOutputBytes: 1024 } }).execute({ ...context, args });
    assert.equal(limited.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /output limit exceeded/);
    const reason = new FsError('EPIPE');
    await assert.rejects(Promise.resolve(createFfprobeCommand().execute({ ...context, args,
      stdout: { async write() { throw reason; } } })), error => error === reason);
    stdout.length = 0;
    stderr.length = 0;
    const recovery = await createFfprobeCommand().execute({ ...context, args });
    assert.equal(recovery.exitCode, 0);
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.deepEqual(Buffer.concat(stdout), complete);
    stdout.length = 0;
    const piped = await createFfprobeCommand().execute({ ...context,
      args: [...args.slice(0, -1), 'pipe:0'], stdin: toByteSource(await readFuseFile(fs, '/source.mkv')) });
    assert.equal(piped.exitCode, 0);
    assert.equal(JSON.parse(Buffer.concat(stdout).toString()).frames.length, frameCount);
    stdout.length = 0;
    const missing = await createFfprobeCommand().execute({ ...context, args: ['-of', 'json', '/missing.mkv'] });
    assert.equal(missing.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /No such file/);
    assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()), {});
  } finally { await fs.destroy(); }
});
