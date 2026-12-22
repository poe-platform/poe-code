import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

const input = Buffer.alloc(4096 * 2 * 2);
for (let i = 0; i < input.length / 2; i++) input.writeInt16LE(i - 4096, i * 2);

// FFmpeg 7.0.2 records 4096 stereo frames for both presets: ar in a preset
// configures the encoder after filtering, unlike CLI -ar which resamples.
for (const [options, rate, frames] of [
  [['-apre', 'tinyA'], 8000, 4096],
  [['-apre', 'tinyB'], 16000, 4096],
  [['-ar', '16000'], 16000, 8192]
] as const) {
  test(`preserves sample-rate semantics for ${options.join(' ')}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, '/in', input);
    await writeFuseFile(fs, '/tinyA.ffpreset', new TextEncoder().encode('acodec=pcm_s16le\nar=8000\n'));
    await writeFuseFile(fs, '/tinyB.ffpreset', new TextEncoder().encode('acodec=pcm_s16le\nar=16000\n'));
    let stderr = '';
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-v', 'error', '-y', '-f', 's16le', '-ar', '8000', '-ac', '2',
        '-i', '/in', ...options, '-f', 'wav', '/out'],
      fs, cwd: '/', env: { FFMPEG_DATADIR: '/' }, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.equal(reserved, 0);
    const wav = Buffer.from(await readFuseFile(fs, '/out'));
    const fmt = wav.indexOf('fmt '), data = wav.indexOf('data');
    assert.equal(wav.readUInt16LE(fmt + 8), 1);
    assert.equal(wav.readUInt16LE(fmt + 10), 2);
    assert.equal(wav.readUInt32LE(fmt + 12), rate);
    assert.equal(wav.readUInt32LE(data + 4), frames * 4);
    if (frames === 4096) assert.deepEqual(wav.subarray(data + 8), input);
  });
}

test('preset encoder rates do not leak into later outputs', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, '/in', input);
  await writeFuseFile(fs, '/tinyB.ffpreset', new TextEncoder().encode('acodec=pcm_s16le\nar=16000\n'));
  let stderr = '';
  const result = await createFfmpegCommand().execute({
    command: 'ffmpeg', args: ['-v', 'error', '-f', 's16le', '-ar', '8000', '-ac', '2', '-i', '/in',
      '-apre', 'tinyB', '/preset.wav', '/plain.wav'],
    fs, cwd: '/', env: { FFMPEG_DATADIR: '/' }, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  for (const [path, rate] of [['/preset.wav', 16000], ['/plain.wav', 8000]] as const) {
    const wav = Buffer.from(await readFuseFile(fs, path));
    assert.equal(wav.readUInt32LE(wav.indexOf('fmt ') + 12), rate);
    assert.deepEqual(wav.subarray(wav.indexOf('data') + 8), input);
  }
});

for (const [preset, maxInputBytes, diagnostic] of [
  ['ar=invalid\n', 32768, 'Error'],
  ['ar=0\n', 32768, 'sample rate'],
  ['#'.repeat(256), 128, 'input limit exceeded']
] as const) {
  test(`rejects audio presets with ${diagnostic}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, '/in', input);
    await writeFuseFile(fs, '/bad.ffpreset', new TextEncoder().encode(preset));
    let stderr = '';
    const result = await createFfmpegCommand({ limits: { maxInputBytes } }).execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 's16le', '-ar', '8000', '-ac', '2',
        '-i', '/in', '-apre', 'bad', '/out.wav'],
      fs, cwd: '/', env: { FFMPEG_DATADIR: '/' }, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(diagnostic), stderr);
  });
}
