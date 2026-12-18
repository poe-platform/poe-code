import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand } from './index.js';

for (const phase of ['allocation', 'execution', 'output length'] as const) test(`budget trap during ${phase} discards the engine without re-entry`, async t => {
  const expired = { reason: 'owner refused work' };
  let active = false, checks = 0, live = 0, instances = 0, frees = 0;
  let refuse = true;
  t.mock.method(WebAssembly, 'Instance', function (_module: object, imports: WebAssembly.Imports) {
    instances++;
    const buffer = new ArrayBuffer(65536);
    let trapped = false;
    const work = () => {
      active = true;
      try {
        const check = imports.git_host!.check_budget as () => number;
        assert.equal(check(), 1);
        if (check() === 0) { trapped = true; throw new WebAssembly.RuntimeError('unreachable'); }
      } finally { active = false; }
    };
    const output = new TextEncoder().encode(JSON.stringify({exitCode: 0, stdout: '', stderr: '', entries: null}));
    return { exports: {
      memory: { buffer },
      git_alloc() { if (phase === 'allocation') work(); return 0; },
      git_execute() { if (phase === 'execution') work(); new Uint8Array(buffer, 32768, output.length).set(output); return 32768; },
      git_output_len() { if (phase === 'output length') work(); assert.equal(trapped, false); return output.length; },
      git_free() { frees++; assert.equal(trapped, false, 'must not re-enter a trapped allocator'); },
      git_clear_output() { assert.equal(trapped, false); },
    } };
  });
  const command = createGitCommand({wasmModule: {}});
  const ctx = {command: 'git', args: ['version'], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: (async function* () {})(),
    checkBudget() { if (active && ++checks === 2 && refuse) throw expired; },
    memoryBudget: {reserve(bytes: number) {live += bytes; return () => {live -= bytes;};}},
    stdout: {async write() {assert.equal(refuse, false, 'unexpected output');}}, stderr: {async write() {assert.equal(refuse, false, 'unexpected error output');}},
  } as CommandContext;
  await assert.rejects(command.execute(ctx), error => error === expired);
  assert.equal(checks, 2);
  assert.equal(live, 0);
  assert.equal(frees, 0);
  refuse = false;
  assert.equal((await command.execute(ctx)).exitCode, 0);
  assert.equal(instances, 2);
  assert.equal(frees, 1);
  assert.equal(live, 0);
});
