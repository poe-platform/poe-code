import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import reference from './fixtures/buffer-copy-node22.json' with { type: 'json' };

// Recorded with Node 22.22.0; maintained tests execute only the guest runtime.
for (const profile of ['quickjs', 'safejs']) test(`Buffer.copy preserves error codes, ranges and backing bytes in ${profile}`, async () => {
  let command = createNodeCommand();
  if (profile === 'safejs') {
    const { Budget, run, declareHostOperation, makeFsModule } = await import('@poe-code/safe-js');
    const { createNodeCommand } = await import('./commands/node/index.js');
    command = createNodeCommand({ runtime: { run, declareHostOperation, makeFsModule, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) } });
  }
  const source = await readFile(new URL('./fixtures/buffer-copy.cjs', import.meta.url), 'utf8');
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    const result = await command.execute({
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
