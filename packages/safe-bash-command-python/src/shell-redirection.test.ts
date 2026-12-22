import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommandContext } from 'safe-bash-contracts';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPythonShellCapability } from './shell-capability.js';

test('streamed redirection keeps the capture limit on PIPE output', async t => {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const capability = createPythonShellCapability({ signal, executionScope: {}, cwd: '/', env: {},
    command: 'python', args: [], fs, stdout: { async write() {} }, stderr: { async write() {} },
    stdin: { async *[Symbol.asyncIterator]() {} },
    async invoke(_name, _args, options) {
      await options!.stdout!.write(Uint8Array.of(1, 2, 3, 4));
      await options!.stderr!.write(Uint8Array.of(5, 6, 7));
      return { exitCode: 0 };
    },
  } as CommandContext, { maxBufferedOutputBytes: 2 });
  const events: unknown[] = [];
  await assert.rejects(async () => {
    for await (const event of capability.stream!({ argv: ['tool'], stderrMode: 'capture' }, { signal })) events.push(event);
  }, /output limit/u);
  assert.deepEqual(events, [{ type: 'stdout', data: [1, 2, 3, 4] }]);
});

test('a child cannot hide an output limit with a later read-only write', async t => {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const capability = createPythonShellCapability({ signal, executionScope: {}, cwd: '/', env: {},
    command: 'python', args: [], fs, stdout: { async write() {} }, stderr: { async write() {} },
    stdin: { async *[Symbol.asyncIterator]() {} },
    async invoke(_name, _args, options) {
      await assert.rejects(options!.stdout!.write(Uint8Array.of(1, 2, 3)), /output limit/u);
      await options!.stderr!.write(Uint8Array.of(4));
      return { exitCode: 0 };
    },
  } as CommandContext, { maxOutputBytes: 2 });
  await assert.rejects(capability.call!({ argv: ['tool'], stderrMode: 'unwritable' }, { signal }), /output limit/u);
});
