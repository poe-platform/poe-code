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
  await assert.rejects(Promise.resolve(createGitCommand().execute(context)), error => error === expired);
  assert.equal(lookup.mock.callCount(), 0);
});

test('bundled Git consults its owner inside WASM execution and recovers after refusal', async t => {
  const Instance = WebAssembly.Instance;
  let executing = false, checks = 0, retained = 0;
  t.mock.method(WebAssembly, 'Instance', function (module: WebAssembly.Module, imports: WebAssembly.Imports) {
    const instance = new Instance(module, imports);
    const exports = instance.exports as WebAssembly.Exports & { git_execute(ptr: number, length: number): number };
    return { exports: { ...exports, git_execute(ptr: number, length: number) {
      executing = true;
      try { return exports.git_execute(ptr, length); }
      finally { executing = false; }
    } } };
  });
  const expired = { reason: 'engine work refused' };
  const command = createGitCommand();
  const context = {
    command: 'git', args: ['version'], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    checkBudget() { if (executing && ++checks === 2) throw expired; },
    memoryBudget: { reserve(bytes: number) { retained += bytes; return () => { retained -= bytes; }; } },
    stdin: (async function* () {})(),
    stdout: { async write() { assert.fail('expired engine published stdout'); } },
    stderr: { async write() { assert.fail('expired engine published stderr'); } },
  } as CommandContext;
  await assert.rejects(Promise.resolve(command.execute(context)), error => error === expired);
  assert.equal(checks, 2);
  assert.equal(retained, 0);
  let stdout = '';
  const result = await command.execute({ ...context, checkBudget() {},
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { assert.equal(bytes.length, 0); } },
  });
  assert.equal(result.exitCode, 0);
  assert.ok(stdout.startsWith('git version '));
  assert.equal(retained, 0);
});
