import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

for (const profile of ['quickjs', 'safejs']) {
  for (const fixture of ['buffer-from-views', 'buffer-from-arraylike', 'buffer-from-coercion']) test(`Buffer.from: ${fixture} in ${profile}`, async () => {
    let command = createNodeCommand();
    if (profile === 'safejs') {
      const { Budget, run, declareHostOperation, makeFsModule } = await import('@poe-code/safe-js');
      const { createNodeCommand } = await import('./commands/node/index.js');
      command = createNodeCommand({ runtime: { run, declareHostOperation, makeFsModule, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) } });
    }
    const source = await readFile(new URL(`./fixtures/${fixture}.cjs`, import.meta.url), 'utf8');
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      const result = await command.execute({
        command: 'node', args: ['-e', source], fs, cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, 'ok\n', '']);
    } finally { await fs.destroy(); }
  });
}
