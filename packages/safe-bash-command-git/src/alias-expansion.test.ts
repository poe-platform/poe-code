import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

const encoder = new TextEncoder();

test('real WASM preserves finite alias chains across invocations', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/.git', { recursive: true });
  await writeFuseFile(fs, '/repo/.git/config', encoder.encode('[alias]\na = b\nb = version\n'));
  const run = runner(fs);
  for (let repeat = 0; repeat < 2; repeat++) {
    const result = await run(['a']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /^git version /);
  }
});

test('real WASM preserves budget expiry for aliased commands and can run again', async t => {
  const Instance = WebAssembly.Instance;
  let inEngine = false;
  let checks = 0;
  t.mock.method(WebAssembly, 'Instance', function (module: WebAssembly.Module, imports: WebAssembly.Imports) {
    const check = imports.git_host!.check_budget as () => number;
    return new Instance(module, { ...imports, git_host: { ...imports.git_host, check_budget() {
      inEngine = true;
      try { return check(); }
      finally { inEngine = false; }
    } } });
  });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/.git', { recursive: true });
  await writeFuseFile(fs, '/repo/.git/config', encoder.encode('[alias]\na = b\nb = version\n'));
  const expired = { reason: 'alias budget expired' };
  let retained = 0;
  const command = createGitCommand();
  const ctx = { command: 'git', args: ['a'], cwd: '/repo', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    checkBudget() { if (inEngine && ++checks === 2) throw expired; },
    memoryBudget: { reserve(bytes: number) { retained += bytes; return () => { retained -= bytes; }; } },
    stdout: { async write() { assert.fail('expired execution wrote stdout'); } },
    stderr: { async write() { assert.fail('expired execution wrote stderr'); } },
  } as CommandContext;
  await assert.rejects(command.execute(ctx), error => error === expired);
  assert.equal(checks, 2);
  assert.equal(retained, 0);
  assert.equal((await runner(fs, command)(['a'])).exitCode, 0);
});
