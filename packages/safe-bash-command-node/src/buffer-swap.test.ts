import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import node22 from './fixtures/buffer-swap-node22.json' with { type: 'json' };

// Recorded with Node 22.24.0; Node 24.24.0 and Bun 1.4.2 agree.
// Rows: width, length, offset, backing after one swap, error, identity, restored.
function probe() {
  const rows: unknown[] = [];
  for (const width of [2, 4, 8]) {
    for (const length of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 15, 16, 17, 24, 32]) {
      for (const offset of [0, 3]) {
        const backing = Buffer.alloc(length + 12, 165);
        for (let i = 0; i < length; i++) backing[offset + i] = (i * 31 + 7) & 255;
        const view = backing.subarray(offset, offset + length);
        const before = backing.toString('hex');
        const method = 'swap' + width * 8;
        let returned = null, error = null, restored = null;
        try { returned = Reflect.apply(Reflect.get(view, method), view, []); }
        catch (caught) {
          const failure = caught as Error & { code?: string };
          error = { name: failure.name, code: failure.code };
        }
        const once = backing.toString('hex');
        if (!error) {
          Reflect.apply(Reflect.get(view, method), view, []);
          restored = backing.toString('hex') === before;
        }
        rows.push([width, length, offset, once, error, returned === view, restored]);
      }
    }
  }
  return rows;
}

for (const profile of ['quickjs', 'safejs']) {
  test(`Buffer swaps match recorded Node byte order, view bounds and errors in ${profile}`, async () => {
    let command = createNodeCommand();
    if (profile === 'safejs') {
      const { Budget, run, declareHostOperation, makeFsModule } = await import('@poe-code/safe-js');
      const { createNodeCommand } = await import('./commands/node/index.js');
      command = createNodeCommand({ runtime: { run, declareHostOperation, makeFsModule, createBudget: (options: ConstructorParameters<typeof Budget>[0]) => new Budget(options) } });
    }
    const fs = createMemoryFuseFileSystem();
    let stdout = '', stderr = '';
    try {
      const result = await command.execute({
        command: 'node', args: ['-e', `console.log(JSON.stringify((${probe.toString()})()));`], fs, cwd: '/', env: {},
        signal: new AbortController().signal, stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      const actual = JSON.parse(stdout);
      assert.equal(actual.length, node22.length);
      for (let i = 0; i < node22.length; i++) assert.deepEqual(actual[i], node22[i], `row ${i}`);
    } finally { await fs.destroy(); }
  });
}
