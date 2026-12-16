import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import { createCommandArguments, type CommandContext } from '../../src/contracts/command.js';
import { createFoldCommand } from '../../src/commands/fold/index.js';

test('bundled fold consumes replayable stdin once across repeated operands', async () => {
  const args = createCommandArguments(['-w2', '-', '-']);
  let stdout = '', stderr = '', acquisitions = 0;
  const cleanups: (() => void | Promise<void>)[] = [];
  const context = {
    command: 'fold', args: args.args, argumentValues: args, cwd: '/', env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { acquisitions++; yield new TextEncoder().encode('abcd'); } },
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); },
  } as CommandContext;
  try {
    assert.equal((await createFoldCommand().execute(context)).exitCode, 0);
    assert.equal(stdout, 'ab\ncd');
    assert.equal(stderr, '');
    assert.equal(acquisitions, 1);
  } finally {
    await Promise.all(cleanups.map(cleanup => cleanup()));
  }
});
