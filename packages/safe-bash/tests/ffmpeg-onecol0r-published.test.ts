import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand } from '../src/commands/ffmpeg/index.js';

test('bundled ffmpeg generates three opaque blue onecol0r frames', async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = '';
  const result = await createFfmpegCommand().execute({
    command: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i',
      'frei0r_src=size=32x32:framerate=4:filter_name=onecol0r:filter_params=blue',
      '-frames:v', '3', '-pix_fmt', 'rgba', '-bitexact', '-f', 'rawvideo', '/out'],
    fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, '');
  assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out')),
    Buffer.alloc(32 * 32 * 4 * 3, Buffer.from('0000ffff', 'hex')));
});
