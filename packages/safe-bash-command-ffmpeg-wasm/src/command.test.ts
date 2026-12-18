import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

test('native FFmpeg encodes virtual audio and ffprobe reads its metadata', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'ffmpeg', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    const encoded = await createFfmpegCommand().execute({ ...context, args: ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=8000:duration=0.1', '/tone.wav'] });
    assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
    const bytes = await readFuseFile(fs, '/tone.wav');
    assert.equal(new TextDecoder().decode(bytes.slice(0,4)), 'RIFF');
    const probe = await createFfprobeCommand().execute({ ...context, command: 'ffprobe', args: ['-v', 'error', '-show_streams', '-of', 'json', '/tone.wav'] });
    assert.equal(probe.exitCode, 0, Buffer.concat(stderr).toString());
    const stream = JSON.parse(Buffer.concat(stdout).toString()).streams[0];
    assert.equal(stream.codec_name, 'pcm_s16le');
    assert.equal(stream.sample_rate, '8000');
  } finally { await fs.destroy(); }
});

test('cancellation retires a running FFmpeg job and preserves the caller reason', async () => {
  const fs = createMemoryFuseFileSystem();
  const abort = new AbortController();
  const reason = new Error('stop media');
  try {
    const result = createFfmpegCommand().execute({ command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i', 'sine', '-f', 's16le', 'pipe:1'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() { abort.abort(reason); } },
      stderr: { async write() {} }, signal: abort.signal });
    await assert.rejects(Promise.resolve(result), error => error === reason);
  } finally { await fs.destroy(); }
});

test('native failure produces a shell exit status', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await createFfmpegCommand().execute({ command: 'ffmpeg', args: ['-not-a-real-option'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() {} },
      stderr: { async write() {} }, signal: AbortSignal.timeout(10000) });
    assert.ok(result.exitCode > 0 && result.exitCode < 256, `invalid shell status ${result.exitCode}`);
  } finally { await fs.destroy(); }
});

test('H.264 and MP3 outputs decode and probe through virtual files', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: 'ffmpeg', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
    signal: AbortSignal.timeout(10000) };
  try {
    for (const [source, codec, filename, expected] of [
      ['testsrc2=size=32x24:rate=5:duration=0.2', 'libx264', '/video.mp4', 'h264'],
      ['sine=frequency=440:duration=0.1', 'libmp3lame', '/audio.mp3', 'mp3'],
    ]) {
      const result = await createFfmpegCommand().execute({ ...context,
        args: ['-v', 'error', '-f', 'lavfi', '-i', source!, '-c', codec!, filename!] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      stdout.length = 0;
      const probe = await createFfprobeCommand().execute({ ...context, command: 'ffprobe',
        args: ['-v', 'error', '-show_streams', '-of', 'json', filename!] });
      assert.equal(probe.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(JSON.parse(Buffer.concat(stdout).toString()).streams[0].codec_name, expected);
      const decoded = await createFfmpegCommand().execute({ ...context,
        args: ['-v', 'error', '-i', filename!, '-f', 'null', '-'] });
      assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    }
  } finally { await fs.destroy(); }
});

test('PNG frames encode and decode through virtual files', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
  const context = { command: 'ffmpeg', fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000) };
  try {
    const encoded = await createFfmpegCommand().execute({ ...context,
      args: ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=2x2:d=0.04', '-frames:v', '1', '/frame.png'] });
    assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
    const decoded = await createFfmpegCommand().execute({ ...context,
      args: ['-v', 'error', '-i', '/frame.png', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    const pixels = Buffer.concat(stdout);
    assert.equal(pixels.length, 12);
    assert.ok(pixels[0]! >= 250 && pixels[1]! <= 3 && pixels[2]! <= 3);
  } finally { await fs.destroy(); }
});

test('output limits terminate an otherwise unbounded source and release memory', async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [];
  let reservation = 0;
  try {
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 1024 } }).execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i', 'sine', '-f', 's16le', 'pipe:1'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000),
      memoryBudget: { reserve(bytes) { reservation += bytes; return () => { reservation -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /output limit exceeded/);
    assert.equal(reservation, 0);
  } finally { await fs.destroy(); }
});
