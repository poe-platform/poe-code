import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createFfprobeCommand } from '../src/commands/ffprobe/index.js';

for (const fixture of ['nonuniform', 'h264-tff', 'h264-bff']) {
  test(`bundled FFprobe reports MP4 SEI on frame zero for ${fixture}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/${fixture}.mp4`, import.meta.url));
      await writeFuseFile(fs, '/in.mp4', bytes);
      let stdout = '', stderr = '';
      const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 5000 } }).execute({
        command: 'ffprobe', args: ['-v', 'error', '-show_entries', 'frame=width:frame_side_data=side_data_type', '-of', 'json', '/in.mp4'],
        fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(JSON.parse(stdout), { frames: Array.from({ length: fixture === 'nonuniform' ? 5 : 2 }, (_, i) => ({
        width: 32,
        ...(i === 0 ? { side_data_list: [{ side_data_type: 'H.26[45] User Data Unregistered SEI message' }] } : {})
      })) });
    } finally { await fs.destroy(); }
  });
}
