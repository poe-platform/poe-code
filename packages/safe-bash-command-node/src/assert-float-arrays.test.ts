import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import reference from './fixtures/assert-float-arrays-node.json' with { type: 'json' };

// Recorded with Node 22.23.5 and 24.22.3; both produce the same rows.
// Outcomes: signed zero, NaN, equal/unequal finite, length, offset, own property.
test('deep float-array assertions match recorded Node loose and strict comparisons', async () => {
  const source = await readFile(new URL('./fixtures/assert-float-arrays.cjs', import.meta.url), 'utf8');
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand().execute({
      command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(stdout), reference);
  } finally { await fs.destroy(); }
});
