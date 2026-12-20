import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createFfprobeCommand } from '../src/commands/ffprobe/index.js';

const bytes = readFileSync(new URL('../../mp4-ast/src/fixtures/st3d-movie-rotation.mp4', import.meta.url));
test('bundled FFprobe reports stereo packing after the display matrix', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.mp4', bytes);
    let stdout = '', stderr = '';
    const result = await createFfprobeCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 8192, timeoutMs: 5000 } }).execute({
      command: 'ffprobe', args: ['-v', 'error', '-show_entries', 'stream=index:stream_side_data=side_data_type,type,inverted,displaymatrix,rotation', '-of', 'json', '/in.mp4'],
      fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(stdout).streams[0].side_data_list, [
      { side_data_type: 'Display Matrix', displaymatrix: '\n00000000:            0      -65536           0\n00000001:        65536           0           0\n00000002:            0           0  1073741824\n', rotation: 90 },
      { side_data_type: 'Stereo 3D', type: 'side by side', inverted: 0 }
    ]);
  } finally { await fs.destroy(); }
});
