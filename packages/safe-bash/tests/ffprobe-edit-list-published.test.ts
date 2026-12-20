import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createFfprobeCommand } from '../src/commands/ffprobe/index.js';

// Recorded FFprobe n7.0.2 packet counts for two 360 ms AAC edit segments.
for (const [name, editedCount] of [['repeated', '36'], ['shifted', '42']]) {
  const bytes = readFileSync(new URL(`./fixtures/ffprobe-edit-list-${name}.m4a`, import.meta.url));
  for (const advanced of ['0', '1']) test(`published FFprobe ${name} advanced_editlist=${advanced}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in.m4a', bytes);
      let stdout = '', stderr = '';
      const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 1000 } }).execute({
        command: 'ffprobe', args: ['-v', 'error', '-f', 'mov', '-advanced_editlist', advanced,
          '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'json', '/in.m4a'],
        fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(JSON.parse(stdout).streams, [{ nb_read_packets: advanced === '1' ? editedCount : '35' }]);
    } finally { await fs.destroy(); }
  });
}
