import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';

test('version aliases use the real WASM without filesystem, HTTP or stdin access', async t => {
  const fs = createMemoryFuseFileSystem();
  const filesystem = ['lookup', 'getattr', 'readdir', 'open', 'read'] as const;
  const accesses = filesystem.map(name => t.mock.method(fs, name));
  const http = t.mock.fn(async () => { throw new Error('unexpected HTTP request'); });
  const command = createGitCommand({ http });
  const budget = t.mock.fn();
  let stdinReads = 0;
  let expected: string | undefined;
  for (const arg of ['--version', 'version', '-v']) {
    let stdout = '', stderr = '';
    const context = {
      command: 'git', args: [arg], cwd: '/', env: {}, fs,
      signal: new AbortController().signal, checkBudget: budget,
      stdin: (async function* () { stdinReads++; yield new Uint8Array(); })(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    const result = await command.execute(context);
    assert.equal(result.exitCode, 0, `${arg}: ${stderr}`);
    assert.equal(stderr, '', arg);
    assert.ok(stdout.startsWith('git version '));
    expected ??= stdout;
    assert.equal(stdout, expected, arg);
    const expired = new Error('budget expired');
    await assert.rejects(command.execute({ ...context, checkBudget() { throw expired; } }), error => error === expired);
  }
  for (const access of accesses) assert.equal(access.mock.callCount(), 0);
  assert.equal(http.mock.callCount(), 0);
  assert.equal(stdinReads, 0);
  assert.ok(budget.mock.callCount() > 0);
});
