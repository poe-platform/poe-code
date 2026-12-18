import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import { createCommandArguments } from '../../src/contracts/command.js';
import { FsError } from '../../src/contracts/errors.js';
import { createFoldCommand } from '../../src/commands/stream-inspection/fold.js';
import { settings } from '../../src/commands/stream-inspection/shared.js';

test('bundled fold family retains buffered text after a partial stdin failure', async () => {
  const args = createCommandArguments([]);
  let stdout = '', stderr = '', pulls = 0, closes = 0;
  const result = await createFoldCommand(settings({})).execute({
    command: 'fold', args: args.args, argumentValues: args, cwd: '/', env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { return {
      async next() {
        if (++pulls === 1) return { done: false as const, value: new TextEncoder().encode('line\nabc') };
        throw new FsError('EIO');
      },
      async return() { closes++; return { done: true as const, value: undefined }; },
    }; } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, 'line\nabc');
  assert.match(stderr, /input\/output error/);
  assert.equal(pulls, 2);
  assert.equal(closes, 1);
});
