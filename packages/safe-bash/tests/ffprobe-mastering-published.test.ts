import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createFfprobeCommand } from '../src/commands/ffprobe/index.js';

const cases = JSON.parse(readFileSync(new URL('../../mp4-ast/src/fixtures/mdcv/expected.json', import.meta.url), 'utf8')) as {
  name: string; expected: { streams: { index: number; side_data_list: Record<string, unknown>[] }[] };
}[];
for (const { name, expected } of cases) test(`bundled FFprobe exposes MP4 ${name} HDR side data`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.mp4', readFileSync(new URL(`../../mp4-ast/src/fixtures/mdcv/${name}.mp4`, import.meta.url)));
    const sideData = expected.streams[0]!.side_data_list;
    for (const [selection, stream] of [
      ['stream=index:stream_side_data', expected.streams[0]],
      ['stream=index:stream_side_data=side_data_type', { index: 0, side_data_list: sideData.map(({ side_data_type }) => ({ side_data_type })) }],
      ['stream=width,height', { width: 32, height: name.startsWith('nonuniform') ? 24 : 16, side_data_list: sideData.map(() => ({})) }]
    ] as const) {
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
      assert.deepEqual(JSON.parse(stdout).streams, [stream]);
    }
  } finally { await fs.destroy(); }
});
