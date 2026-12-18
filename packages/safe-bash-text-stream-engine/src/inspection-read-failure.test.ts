import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { FsError } from 'safe-bash-contracts';
import { command, InputFailure, settings } from './stream-inspection/shared.js';

test('inspection callbacks can identify read failures and preserve the original diagnostic', async () => {
  const failure = new FsError('EIO');
  let caught = false, stderr = '';
  const result = await command('fold', settings({}), async session => {
    await session.files(['-'], async source => {
      try { for await (const chunk of source) await session.output(chunk); }
      catch (error) {
        assert.ok(error instanceof InputFailure);
        assert.equal(error.original, failure);
        caught = true;
        throw error;
      }
    });
  }).execute({
    command: 'fold', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    stdin: { [Symbol.asyncIterator]() { return { async next() { throw failure; } }; } },
    signal: new AbortController().signal,
    stdout: { async write() { assert.fail('unexpected output'); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(caught, true);
  assert.equal(result.exitCode, 1);
  assert.equal(stderr, `fold: ${failure.message}\n`);
});
