import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import type { CommandContext } from 'safe-bash-contracts';
import { createFdCommand, evalSyncFd } from './index.js';

const template = 'literal/{}|{/}|{//}|{.}|{/.}/{{/}}';

async function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  await writeFuseFile(fs, '/work/sub/a.txt', new Uint8Array());
  let stdout = '', stderr = '';
  const calls: string[][] = [];
  const context: CommandContext = {
    command: 'fd', args: ['-I', ...args], cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
  };
  return { context, calls, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

// fd v10.2.0 selects components before replacing separators inside placeholders.
for (const separator of ['::', '', '\\']) {
  const expected = `literal/sub${separator}a.txt|a.txt|sub|sub${separator}a|a/{/}`;
  for (const sync of [false, true]) test(`template components with ${JSON.stringify(separator)} (${sync ? 'sync' : 'async'})`, async () => {
    const args = ['--path-separator', separator, '--format', template, '', 'sub'];
    if (sync) {
      assert.equal(evalSyncFd(['-I', ...args], '/work', path => path === '/work/sub'
        ? { type: 'directory', size: 0, children: [{ name: 'a.txt', type: 'file', size: 0 }] }
        : undefined), expected + '\n');
      return;
    }
    const f = await fixture(args);
    assert.equal((await createFdCommand().execute(f.context)).exitCode, 0, f.stderr);
    assert.equal(f.stdout, expected + '\n');
    assert.equal(f.stderr, '');
  });
  test(`per-result execution components with ${JSON.stringify(separator)}`, async () => {
    const f = await fixture(['--path-separator', separator, '', 'sub', '-x', 'inspect', template]);
    assert.equal((await createFdCommand().execute(f.context)).exitCode, 0, f.stderr);
    assert.deepEqual(f.calls, [['inspect', expected]]);
    assert.equal(f.stdout, '');
    assert.equal(f.stderr, '');
  });
}

for (const placeholder of ['{}', '{/}', '{//}', '{.}', '{/.}', undefined]) test(`batch execution separator: ${placeholder ?? 'implicit path'}`, async () => {
  const args = ['--path-separator', '::', '', 'sub', '-X', 'inspect'];
  if (placeholder !== undefined) args.push('literal/' + placeholder);
  const f = await fixture(args);
  assert.equal((await createFdCommand().execute(f.context)).exitCode, 0, f.stderr);
  const expansions: Record<string, string> = { '{}': 'sub::a.txt', '{/}': 'a.txt', '{//}': 'sub', '{.}': 'sub::a', '{/.}': 'a' };
  assert.deepEqual(f.calls, [['inspect', placeholder === undefined ? 'sub::a.txt' : 'literal/' + expansions[placeholder]]]);
});

for (const execute of [false, true]) test(`separator expansion is admitted before allocation (${execute ? 'exec' : 'format'})`, async t => {
  const separator = ':'.repeat(128), reason = new Error('expansion exceeds memory');
  const replaceAll = String.prototype.replaceAll;
  let expansions = 0;
  t.mock.method(String.prototype, 'replaceAll', function (this: string, ...args: Parameters<typeof replaceAll>) {
    if (args[0] === '/') expansions++;
    return replaceAll.apply(this, args);
  });
  for (const placeholder of ['{/}', '{}']) {
    const format = placeholder.repeat(256);
    const f = await fixture(['--path-separator', separator, ...(execute
      ? ['', 'sub', '-x', 'inspect', format] : ['--format', format, '', 'sub'])]);
    let live = 0;
    expansions = 0;
    const run = async () => createFdCommand().execute({ ...f.context, memoryBudget: {
      reserve(bytes) {
        if (live + bytes > 200_000) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      },
    } });
    if (placeholder === '{/}') {
      assert.equal((await run()).exitCode, 0, f.stderr);
      if (execute) assert.deepEqual(f.calls, [['inspect', 'a.txt'.repeat(256)]]);
      else assert.equal(f.stdout, 'a.txt'.repeat(256) + '\n');
    } else {
      await assert.rejects(run(), error => error === reason);
      assert.equal(expansions, 0, 'reject before allocating separator replacements');
      assert.equal(f.stdout, '');
      assert.deepEqual(f.calls, []);
    }
    assert.equal(live, 0, 'release all reservations');
  }
});
