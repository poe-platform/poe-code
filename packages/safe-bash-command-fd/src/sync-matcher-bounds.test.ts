import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd, type SyncFdVfsNode } from './index.js';

const names = ['aaaa!', 'aaab', 'b.txt'];
const directory: SyncFdVfsNode = { type: 'directory', size: 0,
  children: names.map(name => ({ name, type: 'file', size: 0 })) };

for (const args of [
  ['(a|aa)+$'],
  ['-g', '*a*a*a*b'],
  ['-g', '*a*'],
  ['-E', '*a*a*a*b'],
]) test(`fd sync declines backtracking patterns: ${args.join(' ')}`, () => {
  assert.equal(evalSyncFd(['-I', ...args], '/work', () => {
    assert.fail('decline before filesystem traversal');
  }), undefined);
});

for (const [args, expected] of [
  [[], 'aaaa!\naaab\nb.txt\n'],
  [['-F', 'aaa'], 'aaaa!\naaab\n'],
  [['-g', 'aaab'], 'aaab\n'],
  [['-g', '*.txt'], 'b.txt\n'],
  [['-g', 'a*b'], 'aaab\n'],
  [['-g', 'aaa?'], 'aaab\n'],
  [['-E', '*.txt'], 'aaaa!\naaab\n'],
] as const) test(`fd sync keeps bounded matches: ${args.join(' ')}`, () => {
  assert.equal(evalSyncFd(['-I', ...args], '/work', path => path === '/work' ? directory : undefined), expected);
});

for (const [args, expected] of [
  [['(a|aa)+$'], ''],
  [['-g', '*a*a*a*b'], 'aaab\n'],
  [['-E', '*a*a*a*b'], 'aaaa!\nb.txt\n'],
] as const) test(`fd async accounts for delegated patterns: ${args.join(' ')}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, '/work');
  for (const name of names) await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  for (const maxRegexSteps of [undefined, 1]) {
    let stdout = '', stderr = '';
    const result = await createFdCommand(maxRegexSteps === undefined ? {} : { maxRegexSteps }).execute({
      command: 'fd', args: ['-I', ...args], cwd: '/work', env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, maxRegexSteps === undefined ? 0 : 1, stderr);
    assert.equal(stdout, maxRegexSteps === undefined ? expected : '');
    if (maxRegexSteps === undefined) assert.equal(stderr, '');
    else assert.match(stderr, /limit exceeded/);
  }
});
