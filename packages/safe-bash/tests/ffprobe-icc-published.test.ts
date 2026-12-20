import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createFfprobeCommand } from '../src/commands/ffprobe/index.js';

const root = new URL('../../mp4-ast/src/fixtures/icc/', import.meta.url);
const cases = JSON.parse(readFileSync(new URL('expected.json', root), 'utf8')) as {
  name: string; expected: { streams: { index: number; side_data_list: Record<string, unknown>[] }[] };
}[];
for (const { name, expected } of cases) test(`bundled FFprobe reports ${name} ICC stream metadata`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.mp4', readFileSync(new URL(`${name}.mp4`, root)));
    let stdout = '', stderr = '';
    const result = await createFfprobeCommand({ limits: { maxInputBytes: 8192, maxOutputBytes: 8192, timeoutMs: 5000 } }).execute({
      command: 'ffprobe', args: ['-v', 'error', '-show_entries', 'stream=index:stream_side_data', '-of', 'json', '/in.mp4'],
      fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(stdout).streams, expected.streams);
  } finally { await fs.destroy(); }
});
