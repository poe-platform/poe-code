import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createFfprobeCommand } from '../src/commands/ffprobe/index.js';

// Recorded FFprobe 5.1.4 fields. Newer FFprobe adds unrelated Stereo 3D fields.
const cases = JSON.parse(readFileSync(new URL('./fixtures/gspherical/expected.json', import.meta.url), 'utf8')) as {
  name: string; dimensions: { width: number; height: number }; expected: { index: number; side_data_list?: Record<string, unknown>[] };
}[];

for (const { name, dimensions, expected } of cases) test(`bundled FFprobe reads legacy GSpherical ${name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.mp4', readFileSync(new URL(`./fixtures/gspherical/${name}.mp4`, import.meta.url)));
    for (const selection of ['stream=index:stream_side_data', 'stream=index:stream_side_data=side_data_type', 'stream=width,height']) {
      let stdout = '', stderr = '';
      const result = await createFfprobeCommand({ limits: { maxInputBytes: 4096, maxOutputBytes: 8192, timeoutMs: 5000 } }).execute({
        command: 'ffprobe', args: ['-v', 'error', '-show_entries', selection, '-of', 'json', '/in.mp4'],
        fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const output = JSON.parse(stdout);
      assert.equal(output.streams.length, 1);
      const stream = output.streams[0];
      assert.equal(stream.side_data_list?.length ?? 0, expected.side_data_list?.length ?? 0);
      if (selection === 'stream=index:stream_side_data') {
        assert.partialDeepStrictEqual(stream, expected);
      } else if (selection.endsWith('side_data_type')) {
        assert.deepEqual(stream, { index: 0, ...(expected.side_data_list ? {
          side_data_list: expected.side_data_list.map(({ side_data_type }) => ({ side_data_type }))
        } : {}) });
      } else {
        assert.deepEqual(stream, { ...dimensions, ...(expected.side_data_list ? {
          side_data_list: expected.side_data_list.map(() => ({}))
        } : {}) });
      }
    }
  } finally { await fs.destroy(); }
});
