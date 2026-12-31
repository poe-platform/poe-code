import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

test('events.once cancels waits and removes only its own listeners on every settlement path', async () => {
  const source = await readFile(new URL('./fixtures/events-once.cjs', import.meta.url), 'utf8');
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, '120 cases passed\nintegration passed\n', '']);
  } finally { await fs.destroy(); }
});
