import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './commands/node/index.js';
import { createNodeCommand as createPortableNodeCommand } from './commands/node/browser.js';

for (const [entry, factory] of Object.entries({ public: createNodeCommand, portable: createPortableNodeCommand })) {
  test(`AggregateError deep assertions match recorded Node results through the ${entry} entry`, async () => {
    const source = await readFile(new URL('./fixtures/assert-aggregate-error.cjs', import.meta.url), 'utf8');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      const result = await factory().execute({
        command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, '240 aggregate comparisons passed\n');
      assert.equal(stderr, '');
    } finally { await fs.destroy(); }
  });
}
