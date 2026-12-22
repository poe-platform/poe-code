import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand } from '../src/commands/ffmpeg/index.js';

test('bundled ffmpeg generates two test_pat_B color-bar frames at 4 fps', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = '';
  const result = await createFfmpegCommand().execute({
    command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i',
      'frei0r_src=size=32x32:framerate=4:filter_name=test_pat_B:filter_params=0x0000ff',
      '-t', '0.5', '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out'],
    fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, '');
  // Recorded FFmpeg 7.0.2 / frei0r 1.8.0 output: eight opaque bars per row.
  const row = Buffer.from([
    'ffffffff', 'ffff00ff', '00ffffff', '00ff00ff',
    'ff00ffff', 'ff0000ff', '0000ffff', '000000ff',
  ].map(pixel => pixel.repeat(4)).join(''), 'hex');
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out')), Buffer.alloc(8192, row));
});
