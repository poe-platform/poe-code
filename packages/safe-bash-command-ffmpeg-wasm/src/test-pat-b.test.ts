import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// FFmpeg 7.0.2 / frei0r 1.8.0: both recordings contain two identical
// 32x32 RGBA frames. Every row has these eight opaque four-pixel bars.
const row = Buffer.from([
  'ffffffff', 'ffff00ff', '00ffffff', '00ff00ff',
  'ff00ffff', 'ff0000ff', '0000ffff', '000000ff',
].map(pixel => pixel.repeat(4)).join(''), 'hex');

for (const [params, rate, duration] of [
  [':filter_params=0x0000ff', '4', '0.5'],
  ['', '8/3', '0.75'],
  [':filter_params=0', '4', '0.5'],
]) {
  test(`test_pat_B color bars at ${rate} fps for ${duration} seconds ${params}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = '';
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i',
        `frei0r_src=size=32x32:framerate=${rate}:filter_name=test_pat_B${params}`,
        '-t', duration!, '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out')), Buffer.alloc(8192, row));
  });
}

for (const params of ['1', 'invalid']) {
  test(`test_pat_B rejects unsupported or invalid pattern ${params}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i',
        `frei0r_src=filter_name=test_pat_B:filter_params=${params}`,
        '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write() { assert.fail('output from invalid pattern'); } },
    });
    assert.notEqual(result.exitCode, 0);
  });
}
