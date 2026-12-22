import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

// FFmpeg 7.0.2 / frei0r 1.8.0 recordings: each of the three frames is
// uniformly this RGBA pixel at widths 32, 64 and 96, height 32.
for (const [color, pixel] of [['red', 'ff0000ff'], ['blue', '0000ffff'], ['yellow', 'ffff00ff']]) {
  for (const width of [32, 64, 96]) {
    test(`onecol0r ${color} at ${width}x32 retains RGBA and 4 fps timestamps`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stderr = '';
      const result = await createFfmpegCommand().execute({
        command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i',
          `frei0r_src=size=${width}x32:framerate=4:filter_name=onecol0r:filter_params=${color}`,
          '-frames:v', '3', '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out',
          '-frames:v', '3', '-pix_fmt', 'rgba', '-bitexact', '-f', 'framecrc', '/timing'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out')),
        Buffer.alloc(width * 32 * 4 * 3, Buffer.from(pixel!, 'hex')));
      const timing = new TextDecoder().decode(await readFuseFile(fs, '/timing')).trim().split('\n');
      assert.ok(timing.includes('#tb 0: 1/4'));
      assert.ok(timing.includes(`#dimensions 0: ${width}x32`));
      assert.deepEqual(timing.filter(line => !line.startsWith('#')).map(line =>
        line.split(',').slice(0, 5).map(Number)),
      [0, 1, 2].map(pts => [0, pts, pts, 1, width * 32 * 4]));
    });
  }
}

for (const source of ['filter_name=unknown', 'filter_name=onecol0r:filter_params=invalid-color']) {
  test(`frei0r_src rejects ${source}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = '';
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i', `frei0r_src=${source}`,
        '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'],
      fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail('output from invalid source'); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(source.includes('unknown') ? 'supports only onecol0r' : 'Cannot find color'));
  });
}
