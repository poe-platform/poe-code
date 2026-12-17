import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

for (const scenario of [
  'oversized', 'at cap', 'small', 'custom', 'no Bun', 'no Bun gc',
  'existing gc', 'existing gc throws', 'Bun gc throws', 'execute throws',
  'free throws', 'multiple executions',
] as const) {
  test(`optional Bun collection: ${scenario}`, async (t) => {
    const globals = globalThis as typeof globalThis & {
      gc?: () => void;
      Bun?: { gc?: (sync: boolean) => void };
    };
    const gcDescriptor = Object.getOwnPropertyDescriptor(globals, 'gc');
    const bunDescriptor = Object.getOwnPropertyDescriptor(globals, 'Bun');
    t.after(() => {
      if (gcDescriptor) Object.defineProperty(globals, 'gc', gcDescriptor);
      else delete globals.gc;
      if (bunDescriptor) Object.defineProperty(globals, 'Bun', bunDescriptor);
      else delete globals.Bun;
    });
    const events: string[] = [];
    let gcCalls = 0;
    Object.defineProperty(globals, 'gc', { configurable: true, value:
      scenario.startsWith('existing gc') ? () => {
        gcCalls++;
        if (scenario === 'existing gc throws') throw new Error('collection failed');
      } : undefined });
    const bun = { gc(sync: boolean) {
      assert.equal(this, bun);
      events.push(`gc:${sync}`);
      if (scenario === 'Bun gc throws') throw new Error('collection failed');
    } };
    Object.defineProperty(globals, 'Bun', { configurable: true, value:
      scenario === 'no Bun' ? undefined : scenario === 'no Bun gc' ? {} : bun });
    let executions = 0;
    const size = scenario === 'small' ? 65536 : (scenario === 'at cap' ? 24 : 25) * 1024 * 1024;
    t.mock.method(WebAssembly, 'Instance', function () {
      const buffer = new ArrayBuffer(size);
      let outputLength = 0;
      return { exports: {
        memory: { buffer },
        git_alloc: () => 0,
        git_execute() {
          executions++;
          if (scenario === 'execute throws') throw new Error('execution failed');
          const output = new TextEncoder().encode(JSON.stringify({
            exitCode: 0, stdout: 'ok\n', stderr: '', entries: null,
            needsStdin: scenario === 'multiple executions' && executions === 1,
          }));
          new Uint8Array(buffer, 0, output.length).set(output);
          outputLength = output.length;
          return 0;
        },
        git_output_len: () => outputLength,
        git_free() {
          events.push('free');
          if (scenario === 'free throws') throw new Error('free failed');
        },
        git_clear_output() { events.push('clear'); },
      } };
    });
    const result = await runner(createMemoryFuseFileSystem(), createGitCommand(
      scenario === 'custom' ? { wasmModule: {} } : {},
    ))(['--version']);
    const failure = scenario === 'execute throws' ? 'execution failed' : scenario === 'free throws' ? 'free failed' : undefined;
    assert.deepEqual(result, failure
      ? { exitCode: 128, stdout: '', stderr: `fatal: ${failure}\n` }
      : { exitCode: 0, stdout: 'ok\n', stderr: '' });
    const expectedEvents = scenario === 'execute throws' ? [] : scenario === 'free throws' ? ['free'] : ['free', 'clear'];
    if (scenario === 'multiple executions') expectedEvents.push('free', 'clear');
    if (!['at cap', 'small', 'custom', 'no Bun', 'no Bun gc', 'existing gc', 'existing gc throws'].includes(scenario)) {
      expectedEvents.push('gc:false');
    }
    assert.deepEqual(events, expectedEvents);
    assert.equal(executions, scenario === 'multiple executions' ? 2 : 1);
    assert.equal(gcCalls, scenario === 'existing gc' ? 2 : scenario === 'existing gc throws' ? 1 : 0);
  });
}
