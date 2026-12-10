import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '../../../src/fs/memory/index.js';
import type { CommandContext } from '../../../src/contracts/command.js';
import { createPythonCommands } from '../../../src/commands/python/index.js';
function invocation(signal = new AbortController().signal) {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: 'python', args: ['-c', 'pass'], cwd: '/', env: {}, fs: fs, signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
    stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  return { context, fs, stdout, stderr, cleanups };
}

test('drained close-time publication failure releases command capacity after confirmed interpreter termination (#4136)', async () => {
  const host = invocation();
  const closeFailure = new Error('cancelled publication');
  const core = host.fs;
  const release = core.release.bind(core);
  let releases = 0;
  core.release = async (...args) => {
    releases++;
    await release(...args);
    throw closeFailure;
  };
  let runs = 0;
  const [command] = createPythonCommands({ maxConcurrentWorkers: 1, createExecutor: () => ({
    async run(start) {
      if (++runs === 1) await start.dispatch({ op: 'open', args: ['/large', 65] });
      return 0;
    },
    async terminate() {},
  }) });
  assert.equal((await command!.execute(host.context)).exitCode, 1);
  assert.equal((await command!.execute(invocation().context)).exitCode, 0);
  assert.equal(runs, 2);
  assert.equal(releases, 1);
});
