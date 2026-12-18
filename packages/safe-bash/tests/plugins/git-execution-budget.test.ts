import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createGitCommand } from '../../src/commands/git/index.js';
import type { CommandContext } from '../../src/contracts/index.js';

test('bundled Git preserves the owning budget reason before filesystem work', async t => {
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, 'lookup');
  const expired = { reason: 'execution expired' };
  const context = {
    command: 'git', args: ['status'], cwd: '/', env: {}, fs,
    signal: new AbortController().signal,
    checkBudget() { throw expired; },
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail('expired execution wrote stdout'); } },
    stderr: { async write() { assert.fail('expired execution wrote stderr'); } },
  } as CommandContext;
  await assert.rejects(createGitCommand().execute(context), error => error === expired);
  assert.equal(lookup.mock.callCount(), 0);
});
