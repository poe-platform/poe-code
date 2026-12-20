import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createFfprobeCommand } from '../src/commands/ffprobe/index.js';

const bytes = readFileSync(new URL('../../mp4-ast/src/fixtures/nclx-transfer.mp4', import.meta.url));
test('bundled FFprobe uses the BT.470 transfer name', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.mp4', bytes);
    let stdout = '', stderr = '';
    const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 5000 } }).execute({
      command: 'ffprobe', args: ['-v', 'error', '-show_entries', 'stream=color_primaries,color_transfer,color_space,color_range,pix_fmt', '-of', 'json', '/in.mp4'],
      fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(stdout).streams, [{
      pix_fmt: 'yuv420p', color_range: 'tv', color_space: 'bt709', color_transfer: 'bt470m', color_primaries: 'bt709'
    }]);
  } finally { await fs.destroy(); }
});
