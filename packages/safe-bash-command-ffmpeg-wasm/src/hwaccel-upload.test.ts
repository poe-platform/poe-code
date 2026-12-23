import assert from 'node:assert/strict';
import { before, it } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));
// FFmpeg 7.0.2 with software Lavapipe, three identical runs: two 16x16 RGBA frames.
const chart = Uint8Array.from({ length: 2048 }, (_, i) =>
  (17 * (Math.floor(i / 4) % 16) + 9 * (Math.floor(i / 64) % 16) +
    57 * (i % 4) + 13 * Math.floor(i / 1024)) % 256);
const keep = new TextEncoder().encode('KEEP');
const input = ['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', '16x16', '-framerate', '4', '-i', '/in.raw'];
const output = ['-vf', 'hwupload,hwdownload,format=rgba', '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out.raw'];

for (const [name, args, exitCode] of [
  ['vulkan', ['-hwaccel', 'vulkan', ...input, ...output], 0],
  ['device zero', ['-hwaccel_device', '0', '-hwaccel', 'vulkan', ...input, ...output], 0],
  ['none', ['-hwaccel', 'none', ...input, ...output], 234],
  ['default', [...input, ...output], 234],
  ['null control', [...input, '-vf', 'null', ...output.slice(2)], 0],
  ['last option wins', ['-hwaccel', 'vulkan', '-hwaccel', 'none', ...input, ...output], 234],
  ['unrelated input device', ['-hwaccel', 'vulkan', ...input, ...input, '-map', '1:v', ...output], 234]
] as const) {
  it(`matches software upload with ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = '', reserved = 0, peak = 0;
    try {
      await writeFuseFile(fs, '/in.raw', chart);
      await writeFuseFile(fs, '/out.raw', keep);
      const result = await createFfmpegCommand({ limits: { memoryBytes: 64 * 1024 * 1024 } }).execute({
        command: 'ffmpeg', args: ['-y', '-v', 'warning', ...args],
        fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) {
          reserved += bytes; peak = Math.max(peak, reserved); return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, exitCode, stderr);
      assert.deepEqual(await readFuseFile(fs, '/out.raw'), exitCode === 0 ? chart : keep);
      assert.deepEqual(await readFuseFile(fs, '/in.raw'), chart);
      assert.equal(reserved, 0);
      assert.ok(peak > 0);
      if (exitCode !== 0) assert.ok(stderr.includes('hardware device reference'), stderr);
    } finally { await fs.destroy(); }
  });
}

for (const mode of ['memory', 'cpu', 'cancel'] as const) {
  it(`preserves ${mode} admission and failed destinations`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(`stop upload: ${mode}`);
    let reserved = 0;
    try {
      await writeFuseFile(fs, '/in.raw', chart);
      await writeFuseFile(fs, '/out.raw', keep);
      const execution = createFfmpegCommand().execute({
        command: 'ffmpeg', args: ['-y', '-v', 'error', '-hwaccel', 'vulkan', ...input, ...output],
        fs, cwd: '/', env: {}, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write() { assert.fail('unexpected stdout'); } }, stderr: { async write() {} },
        checkBudget() {
          if (mode === 'cpu') throw reason;
          if (mode === 'cancel') controller.abort(reason);
        },
        memoryBudget: { reserve(bytes) {
          if (mode === 'memory') throw reason;
          reserved += bytes; return () => { reserved -= bytes; };
        } }
      });
      await assert.rejects(Promise.resolve(execution), error => error === reason);
      assert.equal(reserved, 0);
      assert.deepEqual(await readFuseFile(fs, '/in.raw'), chart);
      assert.deepEqual(await readFuseFile(fs, '/out.raw'), keep);
    } finally { await fs.destroy(); }
  });
}

it('preserves input and destination when input admission rejects the transfer', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.raw', chart);
    await writeFuseFile(fs, '/out.raw', keep);
    let stderr = '';
    const result = await createFfmpegCommand({ limits: { maxInputBytes: 1024 } }).execute({
      command: 'ffmpeg', args: ['-y', '-v', 'error', '-hwaccel', 'vulkan', ...input, ...output],
      fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() { assert.fail('unexpected stdout'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes('limit'), stderr);
    assert.deepEqual(await readFuseFile(fs, '/in.raw'), chart);
    assert.deepEqual(await readFuseFile(fs, '/out.raw'), keep);
  } finally { await fs.destroy(); }
});
