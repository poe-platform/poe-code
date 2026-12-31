import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

for (const [fixture, description, expected] of [
  ['events-once', 'cancels waits and removes only its own listeners on every settlement path', '120 cases passed\nintegration passed\n'],
  ['events-once-removal', 'removes successful waits once while preserving listener order and reentrant emission', 'removal counts passed\nreentrant emission passed\n'],
]) test(`events.once ${description}`, async () => {
  const source = await readFile(new URL(`./fixtures/${fixture}.cjs`, import.meta.url), 'utf8');
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, '']);
  } finally { await fs.destroy(); }
});
