import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { chunks, run } from './helpers.js';

// bzip2 1.0.8 manual, EXIT STATUS: 1 for invocation/I/O errors,
// 2 for corrupt input, 3 for internal consistency errors.
for (const command of ['bzip2', 'bunzip2', 'bzcat']) {
  test(`${command} invalid flags return 1 without touching operands`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/input', Buffer.from('unchanged'));
    for (const flag of ['--invalid', '-@']) {
      const result = await run(command, [flag, '/input'], chunks(), { fs });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.length, 0);
      assert.equal(result.stderr, `${command}: ${flag === '--invalid'
        ? "unrecognized option '--invalid'" : "invalid option -- '@'"}\n`);
      assert.equal(Buffer.from(await readFuseFile(fs, '/input')).toString(), 'unchanged');
      await assert.rejects(statFusePath(fs, '/input.bz2'));
    }
  });
}

test('bzip2 reports unexpected failures before operand processing as internal errors', async () => {
  const failure = new Error('private failure details');
  const seen: unknown[] = [];
  const result = await run('bzip2', ['--help'], chunks(), {
    env: { get BZIP2(): string { throw failure; } },
    onInternalError(error) { seen.push(error); },
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, 'bzip2: internal error\n');
  assert.deepEqual(seen, [failure]);
});
