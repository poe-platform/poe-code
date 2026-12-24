import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded native FFmpeg 7.0.2: three distinct 16x16 YUV420P AV1 frames at 3 fps.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/av1-decode.json.gz', import.meta.url))).toString()) as {
  inputHex: string;
  outputHex: string;
};
const args = ['-v', 'error', '-i', '/video.mkv', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'];

test('AV1 Matroska decodes all three frames to the recorded RGB pixels without hardware', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = Buffer.from(fixture.inputHex, 'hex');
  await writeFuseFile(fs, '/video.mkv', input);
  const output: Buffer[] = [];
  let stderr = '', reserved = 0, peak = 0, checks = 0;
  const result = await createFfmpegCommand().execute({
    command: 'ffmpeg', args, fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { output.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes) {
      reserved += bytes;
      peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(Buffer.concat(output).length, 3 * 16 * 16 * 3);
  assert.deepEqual(Buffer.concat(output), Buffer.from(fixture.outputHex, 'hex'));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/video.mkv')), input);
  assert.ok(checks > 1);
  assert.ok(peak >= 512 * 1024 * 1024);
  assert.equal(reserved, 0);
});

for (const stop of ['cancel', 'budget']) {
  test(`AV1 decoding stops on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, '/video.mkv', Buffer.from(fixture.inputHex, 'hex'));
    const controller = new AbortController();
    const reason = new Error(`stop AV1: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-stream_loop', '-1', ...args],
      fs, cwd: '/', env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === 'cancel') controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === 'budget' && writes) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
